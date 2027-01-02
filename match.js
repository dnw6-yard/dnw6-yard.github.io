/* Yard finder: the pure matching logic (no page, no camera), so it can be tested on its own.
   norm()      a plate or VIN as it is compared: upper case, only A-Z and 0-9 (spaces, hyphens and dots dropped)
   parseLabel() the plate and VIN out of a van label QR: "License Plate: AWI1007" lines, "VIN:WDF...", "VIN - WDF...", JSON, a URL query,
                ";" "," "|" separated fields, or a bare VIN / plate; a 17-character VIN is found anywhere in the text
   bestPlate()  the one plate of the list an OCR reading is, or null when none or more than one fits. A character may differ only by its
                look-alike of the other kind at that position (German plates are letters, then digits: O/0 I/1 Z/2 S/5 G/6 B/8, and Q/D read
                where the plate has a 0); one stray box edge (a 1 in front, an I at the end) may be dropped
   findVan()    the van of the list with this plate or VIN (either one matches)
   plateForVin() the list's plate for a VIN; displayPlate() what a scan shows (the list plate, else the label's plate, else ...last 6 of the VIN)
   near()       how many characters a reading is from the closest list plate, a look-alike swap (K/X, 0/G/D, M/W, E/T, 1/I ...) costing
                nothing: the page says NOT NEEDED for a clear plate reading only when that is more than 2
   Published names (the page uses these): norm, parseQr (= parseLabel), matchPlate (= bestPlate), findVan, plateForVin, displayPlate, near */
(function (root) {
  'use strict';
  var MAX_TEXT = 2000;

  function norm(s) { return String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  var VIN_RE = /(^|[^A-Z0-9])([A-HJ-NPR-Z0-9]{17})(?![A-Z0-9])/;
  var PLATE_KEYS = /^(licen[cs]e(plate|platenumber|no|number)?|plate(number|no)?|kennzeichen|amtlicheskennzeichen|registration(number|no)?|reg(no)?|lp|nummernschild)$/;
  var VIN_KEYS = /^(vin|vinnumber|vinno|fin|fahrgestellnummer|fahrzeugidentnummer|fahrzeugidentifizierungsnummer|chassis(number|no)?)$/;

  function vinIn(s) {                                   // a 17-character VIN (no I, O or Q) anywhere in the text, with at least one digit
    var u = String(s).toUpperCase(), m, re = new RegExp(VIN_RE.source, 'g');
    while ((m = re.exec(u))) { if (/[0-9]/.test(m[2]) && /[A-Z]/.test(m[2])) return m[2]; re.lastIndex = m.index + 1; }
    var n = norm(s);                                    // the VIN written with spaces or hyphens in it
    return /^[A-HJ-NPR-Z0-9]{17}$/.test(n) && /[0-9]/.test(n) ? n : '';
  }

  function fields(t) {                                  // key/value pairs out of lines, "k: v", "k=v", "k - v", ";" "," "|" "&" tab separated, JSON, a URL query
    var out = [];
    var j = null;
    if (/^\s*[{\[]/.test(t)) { try { j = JSON.parse(t); } catch (e) { j = null; } }
    (function walk(o, depth) {
      if (!o || typeof o !== 'object' || depth > 3) return;
      Object.keys(o).slice(0, 50).forEach(function (k) {
        var v = o[k];
        if (v && typeof v === 'object') walk(v, depth + 1); else if (v != null) out.push([k, String(v)]);
      });
    })(j, 0);
    var q = t.indexOf('?');
    if (/^\s*https?:\/\//i.test(t) && q >= 0) t = t.slice(q + 1).replace(/#.*$/, '');
    t.split(/[\r\n;,|&\t]+/).forEach(function (part) {
      var m = /^\s*["']?([A-Za-z][A-Za-z .\-_\/]{0,40}?)["']?\s*(?:[:=]|\s-\s|\s+-\s*|\s*-\s+)\s*["']?(.*?)["']?\s*$/.exec(part);
      if (m) { var v = m[2]; try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) {} out.push([m[1], v]); }
    });
    return out;
  }

  function parseLabel(text) {
    var t = String(text == null ? '' : text).replace(/^\uFEFF/, '').slice(0, MAX_TEXT), out = { plate: '', vin: '' };
    fields(t).forEach(function (kv) {
      var key = kv[0].toLowerCase().replace(/[^a-z]/g, ''), val = kv[1];
      if (!out.vin && VIN_KEYS.test(key)) out.vin = vinIn(val);
      else if (!out.plate && PLATE_KEYS.test(key)) { var p = norm(val); if (p.length >= 2 && p.length <= 10) out.plate = p; }
    });
    if (!out.vin) out.vin = vinIn(t);                   // a VIN anywhere (bare, "VIN WDF...", inside other text)
    if (!out.plate && !out.vin) {                       // a QR with only the plate in it
      var bare = norm(t);
      if (bare.length >= 4 && bare.length <= 10 && t.length <= 20) out.plate = bare;
    }
    return out;
  }

  var D2L = { '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '6': 'G', '8': 'B' };              // a digit read where the plate has a letter
  var L2D = { O: '0', Q: '0', D: '0', I: '1', Z: '2', S: '5', G: '6', B: '8' };            // a letter read where the plate has a digit
  function isDigit(c) { return c >= '0' && c <= '9'; }

  function lookAlike(r, p) {                            // r reads as p when every character is p's, or its look-alike of the OTHER kind at that
    if (r.length !== p.length) return -1;               // position (German plates: letters, then digits): the number of swaps, or -1
    var n = 0;
    for (var i = 0; i < r.length; i++) {
      var a = r[i], b = p[i];
      if (a === b) continue;
      if (isDigit(b) ? (!isDigit(a) && L2D[a] === b) : (isDigit(a) && D2L[a] === b)) { n++; continue; }
      return -1;
    }
    return n;
  }

  function score(r, p) {                                // lower is closer; -1 = this reading is not this plate.
    var s = lookAlike(r, p);                            // A different character is never "close": AWI1008 is not AWI1007 (that van may not be on the list).
    if (s >= 0) return s;
    var best = -1, tries = [];                          // one stray box edge may be dropped, only where no plate can have that character:
    if (/^1/.test(r)) tries.push(r.slice(1));          // a 1 in front (plates start with a letter), an I at the end (plates end in a digit, E or H).
    if (/I$/.test(r)) tries.push(r.slice(0, -1));      // Never a letter in front (D-AB 1234 is not AB 1234) or a 1 at the end (K-AB 121 is not K-AB 12).
    tries.forEach(function (t) { var k = lookAlike(t, p); if (k >= 0 && (best < 0 || k + 10 < best)) best = k + 10; });
    return best;
  }

  function bestPlate(reading, plates) {
    var r = norm(reading);
    if (r.length < 4) return null;
    var seen = {}, hits = [];
    (plates || []).forEach(function (p) {
      var k = norm(p);
      if (!k || seen[k]) return;
      seen[k] = 1;
      var d = score(r, k);
      if (d >= 0) hits.push({ plate: p, d: d });
    });
    var whole = hits.filter(function (h) { return h.d < 10; });
    if (whole.length) hits = whole;                          // a plate the whole reading fits beats one that needs a trim
    if (hits.length !== 1) return null;                     // no plate, or the reading fits two plates: not a clear answer
    return { plate: hits[0].plate, d: hits[0].d };
  }

  function findVan(vans, q) {
    var plate = norm(q && q.plate), vin = norm(q && q.vin);
    if (!plate && !vin) return null;
    for (var i = 0; i < (vans || []).length; i++) {
      var v = vans[i];
      if ((plate && norm(v.plate) === plate) || (vin && norm(v.vin) === vin)) return v;
    }
    return null;
  }

  function plateForVin(vin, vans) {                     // the list's plate for this VIN, as the list writes it, or ''
    var k = norm(vin);
    if (k.length !== 17) return '';
    for (var i = 0; i < (vans || []).length; i++) if (vans[i] && norm(vans[i].vin) === k) return String(vans[i].plate || '');
    return '';
  }

  function displayPlate(q, vans) {                      // what a scan shows: never the long VIN
    q = q || {};
    var v = findVan(vans, q);
    if (v && v.plate) return String(v.plate);
    var p = plateForVin(q.vin, vans) || norm(q.plate);
    if (p) return p;
    var k = norm(q.vin);
    return k ? '\u2026' + k.slice(-6) : '';
  }

  // characters a camera reading confuses on German plates (both ways); a swap between them costs nothing in near()
  var SAME = ['0OQDUCG6', '1IL7T', '2Z', '5S', '6G', '8B3', 'KX', 'MWNH', 'EFT', 'UVWY', 'PRB', 'AR4'];
  function alike(a, b) { return a === b || SAME.some(function (g) { return g.indexOf(a) >= 0 && g.indexOf(b) >= 0; }); }
  function dist(a, b) {                                 // edit distance where a look-alike swap is free
    var D = [], i, j;
    for (i = 0; i <= a.length; i++) { D.push([i]); }
    for (j = 1; j <= b.length; j++) D[0][j] = j;
    for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++)
      D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (alike(a[i - 1], b[j - 1]) ? 0 : 1));
    return D[a.length][b.length];
  }
  function near(reading, plates) {                      // how far the reading is from the closest list plate (0 = the same up to look-alikes);
    var r = norm(reading), best = Infinity;             // Infinity for an empty list or reading
    if (!r) return Infinity;
    (plates || []).forEach(function (p) { var k = norm(p); if (k) best = Math.min(best, dist(r, k)); });
    return best;
  }

  function closest(reading, plates, max, n) {          // the list plates at most max apart from the reading (look-alikes free), closest first
    var r = norm(reading), seen = {}, out = [];         // (equal distance: list order), at most n of them
    if (!r) return [];
    (plates || []).forEach(function (p, i) {
      var k = norm(p); if (!k || seen[k]) return; seen[k] = 1;
      var d = dist(r, k); if (d <= max) out.push({ p: p, d: d, i: i });
    });
    out.sort(function (a, b) { return a.d - b.d || a.i - b.i; });
    return out.slice(0, n).map(function (x) { return x.p; });
  }

  var api = { norm: norm, parseQr: parseLabel, parseLabel: parseLabel, matchPlate: bestPlate, bestPlate: bestPlate, findVan: findVan,
              plateForVin: plateForVin, displayPlate: displayPlate, near: near, closest: closest };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.YFMatch = api;
})(this);
