/* Yard finder phone page: opens straight into the rear camera, looks for a van label QR on every frame and, when none is in view and
   the picture is steady, reads the plate inside the yellow box about once a second: with the plate engine (YFPlate, plate.js), or with
   Tesseract (YFOcr, ocr.js) when the engine cannot start on this phone. The answer fills the screen for 2 s, then stays as a small bar at the
   bottom (verdict, plate, time) until the next answer; a tap on the bar opens it again. The same van answers again once it has been away (a QR:
   no reading of that van, by QR or plate, for 1 s; a plate: the phone moved, or another van was read: its QR, or its plate twice) and is read
   again (a plate: 2 new agreeing readings). Kept in view, it answers again at most about every 5 s (counted from when its last answer closed),
   on a new reading (its QR seen again; its plate: 2 new agreeing readings). After the pick-one screen it stays quiet until it was away. Its QR
   and plate are one van.
   Everything shown is set as textContent (plain text, never markup). Nothing is loaded from any other site. A scan is not a finished check: nothing is ticked or stored per van. */
(function () {
  'use strict';
  var M = window.YFMatch, O = window.YFOcr, P = window.YFPlate, $ = function (id) { return document.getElementById(id); };
  var DE = /^de/i.test(navigator.language || '');
  var T = DE ? {
    on: 'AUF DER LISTE', no: 'NICHT NÖTIG', unsure: 'NICHT SICHER', scanQr: 'QR-Etikett scannen', vans: ' Fahrzeuge auf der heutigen Liste', list: 'Liste ', old: 'Nicht die heutige Liste! ',
    offline: 'Offline · gespeicherte Liste ', loading: 'Liste lädt…', nolist: 'Keine Liste · Empfang prüfen', readQr: 'Gelesen: QR-Etikett',
    readPlate: 'Gelesen: Kennzeichen', readTyped: 'Eingetippt', start: 'Tippen, um die Kamera zu starten', aim: 'Kennzeichen in den Rahmen, oder ein QR-Etikett',
    nocam: 'Kamera nicht verfügbar. Kamera für diese Seite erlauben oder Kennzeichen eintippen.', notLabel: 'Dieser QR ist kein Fahrzeug-Etikett',
    which: 'Welches Fahrzeug ist es?', none: 'Keines davon', byHand: 'Von Hand gewählt', offList: 'nicht auf der heutigen Liste', noneHint: 'QR-Etikett scannen oder Kennzeichen eintippen',
    closer: 'Näher ran', reading: 'Gelesen ', notSure: ' · nicht auf der Liste? QR scannen oder eintippen', steady: ' · ruhig halten', remain: 'Fahrzeuge auf der heutigen Liste: ', type: 'Kennzeichen', noList: 'Die Liste ist noch nicht geladen',
    noOcr: 'Kennzeichen lesen geht auf diesem Handy nicht. Bitte eintippen.',
    ios: 'Zum Home-Bildschirm: Teilen ↑ tippen, dann „Zum Home-Bildschirm“.', android: 'Zum Startbildschirm: Menü ⋮, dann „Zum Startbildschirm hinzufügen“.'
  } : {
    on: 'ON THE LIST', no: 'NOT NEEDED', unsure: 'NOT SURE', scanQr: 'Scan the QR label', vans: ' vans on today\'s list', list: 'List ', old: 'Not today\'s list! ',
    offline: 'Offline · saved list ', loading: 'Loading the list…', nolist: 'No list · check the signal', readQr: 'Read: QR label',
    readPlate: 'Read: plate', readTyped: 'Typed', start: 'Tap to start camera', aim: 'Plate in the box, or any QR label',
    nocam: 'No camera. Allow the camera for this page, or type the plate.', notLabel: 'That QR is not a van label',
    which: 'Which van is it?', none: 'None of these', byHand: 'Chosen by hand', offList: 'not on today\'s list', noneHint: 'Scan the QR label or type the plate',
    closer: 'Move closer', reading: 'Read ', notSure: ' · not on the list? Scan the QR or type it', steady: ' · hold steady', remain: 'Vans on today\'s list: ', type: 'Plate', noList: 'The list has not loaded yet',
    noOcr: 'This phone cannot read plates. Please type it.',
    ios: 'Add to home screen: tap Share ↑, then “Add to Home Screen”.', android: 'Add to home screen: tap the menu ⋮, then “Add to Home screen”.'
  };
  var OLD_TICKS = 'yf_ticks_', CAM_OK = 'yf_cam_ok', A2HS = 'yf_a2hs_done', ENGINE_TRIES = 'yf_plate_tries';
  var S = { list: null, vans: [], cached: false, stream: null, track: null, torch: false, timer: 0, want: false,
            showing: false, hideAt: 0, panel: '', lastOcr: 0, prev: null, steady: 0, run: 0, seen: { id: '', at: 0, away: 0, closed: 0, pick: false }, moving: 0, after: false, last: null,
            audio: null, ocrReady: null, qrMiss: 0, cam: 0, pend: null, reading: false, noEngine: false };

  function store(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function stored(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function when(d) { return DE ? pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '. ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
                                : pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function status(t) { $('status').textContent = t || ''; }
  var norm = M.norm, parseQr = M.parseQr || M.parseLabel;
  function last6(vin) { var n = norm(vin); return n.length > 6 ? '…' + n.slice(-6) : n; }
  function displayPlate(q) {                      // the plate to show, never the long VIN
    if (M.displayPlate) { var d = M.displayPlate(q, S.vans); if (d) return String(d).slice(0, 20); }
    var v = q.vin ? M.findVan(S.vans, { vin: q.vin }) : null;
    return (v && v.plate) || q.plate || last6(q.vin);
  }

  /* ---- the list */
  function time(iso) { var t = new Date(iso).getTime(); return isNaN(t) ? 0 : t; }
  function cmp(a, b) { var x = time(a), y = time(b); return x && y ? x - y : 1; }   // a time that does not parse never counts as older
  function dropOldTicks() {                           // earlier versions ticked vans on the phone: remove what they stored
    try { for (var i = localStorage.length - 1; i >= 0; i--) { var k = localStorage.key(i); if (k && k.indexOf(OLD_TICKS) === 0) localStorage.removeItem(k); } } catch (e) {}
  }
  function header() {
    if (S.last && S.last.day !== new Date().toDateString()) noBar();   // an answer of another day: gone
    var from = $('from');
    from.className = '';
    if (!S.list) { $('left-n').textContent = ''; from.textContent = S.loadFailed ? T.nolist : T.loading; return; }
    $('left-n').textContent = S.vans.length + T.vans;
    var d = new Date(S.list.generated), now = new Date(), t = isNaN(d.getTime()) ? '?' : when(d);
    var old = isNaN(d.getTime()) || d.toDateString() !== now.toDateString();
    from.textContent = (old ? T.old : '') + (S.cached ? T.offline : T.list) + t;   // the list time is always shown; an old or saved list says so
    if (old || S.cached) from.className = 'old';
  }
  function load() {
    return fetch('list.json', { cache: 'no-store', credentials: 'omit' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var cached = r.headers.get('X-YF-Saved') === '1';
      return r.json().then(function (j) { return { j: j, cached: cached }; });
    }).then(function (x) {
      var j = x.j;
      if (!j || typeof j.generated !== 'string' || !Array.isArray(j.vans)) throw new Error('bad list');
      var cur = S.list, same = cur && cur.generated === j.generated;
      if (cur && !same && cmp(j.generated, cur.generated) < 0) { retry(); return; }   // an older list (a saved copy, or a cache on the way): ignored
      S.loadFailed = false;
      if (same) S.cached = S.cached && x.cached;          // the same list fresh from the network: no longer "saved"
      else {
        if (cur) noBar();                              // the last answer was for the old list
        S.list = j; S.cached = x.cached;
        S.vans = j.vans.filter(function (v) { return v && (typeof v.plate === 'string' || typeof v.vin === 'string'); })
          .map(function (v) { return { plate: typeof v.plate === 'string' ? v.plate.slice(0, 20) : '', vin: typeof v.vin === 'string' ? v.vin.slice(0, 20) : '' }; });
      }
      retry();
      header(); if (S.panel === 'remain') fillRemain(); if (S.panel === 'typer') suggest();
      if (!same && S.panel === 'pick') { closePanel(); status(T.noneHint); }   // a new list: its plates were not offered; read again
    }).catch(function () { if (!S.list) S.loadFailed = true; header(); retry(true); });
  }
  function retry(failed) {                             // a saved, old or missing list: ask again (15 s, or 60 s for a fresh list of another day), until today's fresh list is in
    clearTimeout(S.retry);
    var d = S.list && new Date(S.list.generated);
    if (failed || !S.list || S.cached || !d || isNaN(d.getTime()) || d.toDateString() !== new Date().toDateString()) S.retry = setTimeout(load, failed || S.cached ? 15000 : 60000);
  }

  /* ---- sound and vibration */
  function audio() {
    if (S.audio) return S.audio;
    var A = window.AudioContext || window.webkitAudioContext;
    if (!A) return null;
    try { S.audio = new A(); } catch (e) { S.audio = null; }
    return S.audio;
  }
  function beep(kind) {
    var a = audio();
    if (a) try {
      if (a.state !== 'running') a.resume();
      var tones = kind === 'on' ? [[1320, 0, 0.18, 0.35]] : kind === 'unsure' ? [[620, 0, 0.07, 0.25], [520, 0.1, 0.07, 0.25]] : [[300, 0, 0.3, 0.3]];
      tones.forEach(function (t) {
        var o = a.createOscillator(), g = a.createGain(), at = a.currentTime + t[1];
        o.type = 'sine'; o.frequency.value = t[0];
        g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(t[3], at + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, at + t[2]);
        o.connect(g); g.connect(a.destination); o.start(at); o.stop(at + t[2] + 0.02);
      });
    } catch (e) {}
    if (navigator.vibrate) try { navigator.vibrate(kind === 'on' ? [80, 50, 80] : kind === 'unsure' ? [40, 40, 40, 40, 40] : 250); } catch (e) {}
  }
  function unlock() { var a = audio(); if (a && a.state !== 'running') try { a.resume(); } catch (e) {} }

  /* ---- the answer, full screen */
  function show(q, how) {
    if (!S.list) { status(T.noList); return; }
    var v = M.findVan(S.vans, q), kind = v ? 'on' : 'no';   // a van on the list is always green: a scan is not a finished check, nothing is ticked
    var box = $('result');
    box.className = 'result' + (kind === 'on' ? ' on' : '');
    $('verdict').textContent = T[kind];
    $('res-plate').textContent = v ? (v.plate || displayPlate({ vin: v.vin })) : displayPlate(q);
    $('res-sub').textContent = how;
    big(); bar(kind, T[kind], $('res-plate').textContent, how, how === T.byHand ? how : '');
    header(); status('');
    beep(kind);
  }
  function big() {                                     // the big answer (as filled in) for 2 s; the readings so far vote no more
    $('result').hidden = false; S.showing = true; S.run++; S.shownAt = Date.now(); S.pend = null;
    clearTimeout(S.hideT); S.hideT = setTimeout(dismiss, 2000);
  }
  function bar(kind, verdict, plate, sub, note) {      // the last answer, a bar at the bottom of the camera screen until the next one
    var d = new Date();
    S.last = { kind: kind, verdict: verdict, plate: plate, sub: sub, hm: pad(d.getHours()) + ':' + pad(d.getMinutes()), day: d.toDateString() };
    $('last').className = 'last ' + kind;
    $('last-t').textContent = [verdict, plate, S.last.hm].concat(note ? [note] : []).join(' · ');
    $('last').hidden = false; $('cam').className = 'cam has-last';
  }
  function noBar() { S.last = null; $('last').hidden = true; $('cam').className = 'cam'; }
  function reopen() {                                  // a tap on the bar: that answer full screen again (no sound: it is not a new reading)
    var L = S.last;
    if (L && L.day !== new Date().toDateString()) { noBar(); return; }   // an answer of another day: gone
    if (!L || S.showing || S.panel) return;
    $('result').className = 'result' + (L.kind === 'on' ? ' on' : L.kind === 'unsure' ? ' unsure' : '');
    $('verdict').textContent = L.verdict; $('res-plate').textContent = L.plate; $('res-sub').textContent = L.sub + ' · ' + L.hm;   // with its time: an earlier answer
    big(); status('');
  }
  function swapped(a, b) {                             // b is a with two neighbouring characters swapped
    if (a.length !== b.length || a === b) return false;
    for (var i = 0; i + 1 < a.length; i++) if (a.slice(0, i) + a[i + 1] + a[i] + a.slice(i + 2) === b) return true;
    return false;
  }
  var SHAPE = /^[A-Z]{2,5}[1-9][0-9]{0,3}[EH]?$/;     // a German plate (as plate.js): only such a reading is offered as "not on today's list"
  function unsure(plate, seen, cands, guard) {         // a clear plate reading that may be a misread list van.
    S.pend = null;                                     // the readings so far vote no more (the person picks, or taps "None of these")
    var pl = S.vans.map(function (v) { return v.plate; }).filter(Boolean);
    var all = cands || (M.closest ? M.closest(plate, pl, 2, 4) : []), near = all.slice(0, 3);   // the plate engine: the list plates its own
                                                       // per-character alternatives allow (plate.js cands); Tesseract: within 2 characters
    var own = norm(plate);                             // what was read, offered first only when it is a plate no list plate is up to look-alikes
    if (guard || !SHAPE.test(own) || M.findVan(S.vans, { plate: own }) || M.bestPlate(own, pl) || M.near(own, pl) === 0   // (a guard: the reading
        || S.vans.some(function (v) { return !norm(v.plate); }) || all.length > 3   // is a list plate), no list van is known only by its VIN,
        || all.some(function (p) { var n = norm(p); return n.length !== own.length || swapped(n, own); })) own = '';   // every list plate it may
                                                       // be is on the screen, and none of them is the read with one character more or less or
                                                       // two neighbours swapped (easy to miss at a glance)
    if (near.length) { S.seen.pick = true; pick(seen || plate, near, own); return; }   // the list vans it may be, or the plate read: the person picks one,
                                                       // or none (shown: what was read); that reading then stays quiet until it was away, never every 5 s
    var box = $('result');                             // no list plate to offer: amber, and the QR label decides
    box.className = 'result unsure';
    $('verdict').textContent = T.unsure;
    $('res-plate').textContent = String(plate).slice(0, 20);
    $('res-sub').textContent = T.scanQr;
    big(); bar('unsure', T.unsure, $('res-plate').textContent, T.scanQr);
    status('');
    beep('unsure');
  }
  function pick(read, plates, own) {                   // NOT SURE: first the plate read ("· not on today's list": grey NOT NEEDED), then up to 3 list
    $('pick-v').textContent = T.unsure;                // plates it may be (likeliest first): tap the van, or "None of these". Stays until a tap; the
    $('pick-read').textContent = String(read).slice(0, 20);   // camera waits meanwhile
    $('pick-sub').textContent = T.which;
    var ul = $('pick-list'); ul.textContent = '';
    if (own) {
      var o = document.createElement('button'), op = document.createElement('span'), on = document.createElement('span');
      o.type = 'button'; o.className = 'off'; op.textContent = own.slice(0, 20); on.className = 'note'; on.textContent = ' · ' + T.offList;
      o.appendChild(op); o.appendChild(on);
      o.addEventListener('click', function () {
        closePanel();
        if (!M.findVan(S.vans, { plate: own })) show({ plate: own }, T.byHand); else status(T.noneHint);   // grey NOT NEEDED (the list may have changed)
      });
      ul.appendChild(o);
    }
    plates.forEach(function (p) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = String(p).slice(0, 20);
      b.addEventListener('click', function () {
        closePanel();                                  // (the reading stays the last one answered: quiet while it stays in view)
        if (M.findVan(S.vans, { plate: p })) show({ plate: p }, T.byHand);   // only a van of the list now (the list may have changed)
        else status(T.noneHint);
      });
      ul.appendChild(b);
    });
    openPanel('pick'); $('video').pause();
    status('');
    beep('unsure');
  }
  function dismiss() {
    clearTimeout(S.hideT);
    if (!S.showing) return;
    $('result').hidden = true; S.showing = false; S.steady = 0; S.after = true;   // S.prev: the picture from before the answer
    S.seen.at = Date.now();                            // a QR: from the moment the answer closed
    if (!S.seen.pick) S.seen.closed = S.seen.at;       // kept in view: it may answer again 5 s from now
  }
  function who(q) {                                    // the van a reading names: the list van (its QR and its plate are one), else the text read
    var v = M.findVan(S.vans, q);
    return v ? 'V' + norm(v.plate) + '|' + norm(v.vin) : 'R' + (norm(q.vin) || norm(q.plate));
  }
  function away() { if (!S.seen.away) S.seen.away = Date.now(); }   // the van answered last is no longer in view
  var AGAIN = 5000;                                   // a van kept in view answers again at most this often
  function fresh(id, qr, said, votes) {               // may this reading answer? Another van: yes. The van answered last: once it has been
    var now = Date.now(), seen = S.seen;               // away, or 5 s after its last answer closed, and then on a new reading
    var again = seen.closed > 0 && now - seen.closed >= AGAIN;
    function since(t) { return t > 0 && (votes || []).filter(function (v) { return v.said === said && v.at > t; }).length >= 2; }
    if (id !== seen.id) { S.seen = { id: id, at: now, away: 0, closed: 0, pick: false }; return true; }
    if (qr) {                                          // a QR: no reading of this van for 1 s (each one starts the 1 s again), or 5 s on
      if (!again && now - seen.at < 1000) { seen.at = now; return false; }
    } else if (!since(seen.away) && !(again && since(seen.closed))) return false;   // a plate: away, or 5 s on; then 2 readings of it since
    S.seen = { id: id, at: now, away: 0, closed: 0, pick: false };
    return true;
  }

  /* ---- camera */
  function stopCam() {
    clearTimeout(S.timer); S.timer = 0; S.run++; S.cam++;
    if (S.stream) S.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
    S.stream = null; S.track = null; S.torch = false;
    $('video').srcObject = null;
    $('btn-torch').hidden = true; $('btn-torch').className = 'icon';
  }
  function needTap(msg) { $('btn-start').textContent = T.start; $('btn-start').hidden = false; status(msg || ''); }
  function startCam() {
    S.want = true;
    if (S.stream || document.hidden) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { status(T.nocam); return; }
    var cam = ++S.cam;
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }).then(function (st) {
      if (cam !== S.cam || document.hidden) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
      S.stream = st; S.track = st.getVideoTracks()[0] || null;
      var v = $('video'); v.srcObject = st;
      var p = v.play();
      (p && p.then ? p : Promise.resolve()).then(function () {
        if (cam !== S.cam) return;
        store(CAM_OK, '1'); $('btn-start').hidden = true; status(T.aim);
        torchButton(); ocrInit(); tick();
      }, function () { if (cam === S.cam) { stopCam(); needTap(); } });             // the browser wants a tap before it plays the video
    }, function () { stopCam(); store(CAM_OK, null); needTap(T.nocam); });
  }
  function torchButton() {
    var c = {};
    try { c = (S.track && S.track.getCapabilities && S.track.getCapabilities()) || {}; } catch (e) { c = {}; }
    $('btn-torch').hidden = !c.torch;                   // only when this camera has a torch the page can switch
  }
  function toggleTorch() {
    if (!S.track) return;
    var want = !S.torch;
    S.track.applyConstraints({ advanced: [{ torch: want }] }).then(function () {
      S.torch = want; $('btn-torch').className = 'icon' + (want ? ' on' : '');
    }, function () { $('btn-torch').hidden = true; });
  }

  /* ---- the scan loop: a QR on every frame; the plate about once a second when no QR is in view and the picture is steady */
  var work = document.createElement('canvas'), wg = work.getContext('2d', { willReadFrequently: true });
  var thumb = document.createElement('canvas'), tg = thumb.getContext('2d', { willReadFrequently: true });
  thumb.width = 32; thumb.height = 24;
  function scanning() { return !!S.stream && !S.showing && !S.panel && !document.hidden; }
  function tick() {
    clearTimeout(S.timer);
    S.timer = setTimeout(tick, 120);
    var v = $('video');
    if (!scanning() || v.readyState < 2 || !v.videoWidth) return;
    var scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
    work.width = Math.round(v.videoWidth * scale); work.height = Math.round(v.videoHeight * scale);
    wg.drawImage(v, 0, 0, work.width, work.height);
    var img = wg.getImageData(0, 0, work.width, work.height);
    var code = window.jsQR ? window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' }) : null;
    if (code && code.data) {
      S.qrMiss = 0; S.pend = null; S.prev = null;       // (the plate picture is compared afresh after a QR)
      var q = parseQr(code.data);
      if (q.plate || q.vin) { if (!S.list) status(T.noList); else if (fresh(who(q), true)) show(q, T.readQr); }
      else status(T.notLabel);
      return;
    }
    S.qrMiss++;
    tg.drawImage(work, 0, 0, 32, 24);                    // steady: the small picture barely changed since the last frame
    var t = tg.getImageData(0, 0, 32, 24).data, diff = 0;
    if (S.prev) { for (var i = 0; i < t.length; i += 4) diff += Math.abs(t[i + 1] - S.prev[i + 1]); diff /= 768; }
    S.steady = S.prev && diff < 10 ? S.steady + 1 : 0;
    S.moving = S.prev && diff >= 10 ? S.moving + 1 : 0;
    if (S.moving >= 4 || (S.after && S.moving)) away();   // moving for about 0.5 s, or another picture than before the answer: pointed elsewhere
    S.after = false;
    S.prev = t;
    if (S.steady >= 2 && S.qrMiss >= 2 && Date.now() - S.lastOcr >= 1000) readPlate(false);
  }

  function boxInVideo(m) {                             // the part of the video under the yellow box (+ margin m), in video pixels (object-fit: cover)
    var v = $('video'), vr = v.getBoundingClientRect(), b = $('box').getBoundingClientRect(), vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh || !vr.width) return null;
    var s = Math.max(vr.width / vw, vr.height / vh), ox = (vr.width - vw * s) / 2, oy = (vr.height - vh * s) / 2;
    var mx = b.width * m, my = b.height * m;
    var x = (b.left - mx - vr.left - ox) / s, y = (b.top - my - vr.top - oy) / s, w = (b.width + 2 * mx) / s, h = (b.height + 2 * my) / s;
    x = Math.max(0, x); y = Math.max(0, y); w = Math.min(vw - x, w); h = Math.min(vh - y, h);
    return w > 8 && h > 8 ? { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) } : null;
  }
  function tesseract() {                               // ocr.js: the reader when the plate engine cannot run here
    if (!O || !O.init || !O.readPlate) return Promise.reject(new Error('no reader'));
    return Promise.resolve().then(function () { return O.init('vendor/tesseract/'); }).then(function () { return O; });
  }
  function engine() {                                  // the plate engine when it starts here; else ocr.js, unchanged
    var was = String(stored(ENGINE_TRIES) || '').split(':'), n = +was[0] || 0, at = +was[1] || 0;
    var now = Date.now();                              // two starts that never finished (the phone closed the page: out of memory),
    if (!P || !P.init || S.noEngine || (n >= 2 && at <= now && now - at < 7 * 864e5)) return tesseract();   // or timed out: Tesseract for a week
    store(ENGINE_TRIES, (n + 1) + ':' + now);          // cleared once the engine has started (its start includes one model run)
    return P.init('vendor/').then(function () { store(ENGINE_TRIES, null); return P; }, function (e) {
      if (!/timed out/.test(String(e && e.message))) store(ENGINE_TRIES, n ? n + ':' + at : null);   // a plain failure (no SIMD, no network) is tried again next time
      S.noEngine = true; return tesseract();
    });
  }
  function ocrInit() {
    if (!S.ocrReady) { S.ocrReady = engine(); S.ocrReady.catch(function () { S.ocrReady = null; }); }
    return S.ocrReady;
  }
  function readPlate(force) {
    if ((!O || !O.readPlate) && (!P || !P.readPlate)) { status(T.noOcr); return Promise.resolve(null); }
    if (!S.list || S.reading) return Promise.resolve(null);
    if (!boxInVideo(0)) return Promise.resolve(null);
    S.lastOcr = Date.now(); S.reading = true;
    var run = S.run, list = S.list, plates = S.vans.map(function (v) { return v.plate; }).filter(Boolean), E = null;
    return ocrInit().then(function (e) {
      E = e;
      var box = boxInVideo(E === P ? 0 : 0.08);          // the engine: the box itself (it reads a second, wider crop itself); Tesseract: +8%
      if (!box) return null;
      return E.readPlate($('video'), box, plates).catch(function (err) {   // the plate engine failed while reading: ocr.js from now on
        if (E === P) { S.noEngine = true; S.ocrReady = null; }
        throw err;
      });
    }).then(function (r) {
      S.lastOcr = Date.now(); S.reading = false;
      if (!r || run !== S.run || list !== S.list || (!force && !scanning())) return r;   // a QR answered, the camera stopped or a new list came
                                                                                         // meanwhile: a late reading changes nothing
      var text = norm(r.text), d = 0, vinOnly = false, key = '', said = '';
      if (r.hit && r.hit.plate) key = 'P' + norm(r.hit.plate);
      else if (r.clear && r.read) {                    // a clear reading no list plate fits. The plate engine: NOT NEEDED only when no list plate
        vinOnly = S.vans.some(function (v) { return !norm(v.plate); });   // passes its per-character test (r.cands, plate.js). Tesseract: only when
        var cands = E === P && Array.isArray(r.cands) ? r.cands : null;   // no list plate is within 2 characters (look-alikes count as the same).
        if (cands) { if (!r.guard && !cands.length && !vinOnly) key = 'N' + norm(r.read); }   // Else NOT SURE. A list van known only by its VIN
        else { d = M.near ? M.near(r.read, plates) : 0; if (d > 2 && !vinOnly) key = 'N' + norm(r.read); }   // may be this one: never NOT NEEDED
      }
      // The plate engine: ON THE LIST and NOT NEEDED only when 2 of the last 3 readings (each within 4 s of now, same list) give that same
      // answer and none of them points at another plate (an answer, NOT SURE, or an unclear read of another list plate); NOT SURE at once.
      // Tesseract (ocr.js) answers from one reading, as before.
      var fit = text.length >= 4 && M.bestPlate ? M.bestPlate(text, plates) : null;   // an unclear read of a list plate
      said = key ? key.slice(1) : r.clear && r.read ? norm(r.read) : fit ? norm(fit.plate) : '';
      var now = Date.now(), votes = (S.pend || []).filter(function (v) { return v.run === run && v.list === list && now - v.at < 4000; });
      votes = votes.concat([{ key: key, said: said, run: run, list: list, at: now }]).slice(-3); S.pend = votes;
      var sid = said ? who({ plate: said }) : '';
      if (sid && sid === S.seen.id) S.seen.at = now;   // the van answered last still in view
      else if (sid && votes.filter(function (v) { return v.said === said; }).length >= 2) away();   // another van read twice: pointed elsewhere
      var agreed = E !== P || (key && votes.filter(function (v) { return v.key === key; }).length >= 2 && votes.every(function (v) { return !v.said || v.said === key.slice(1); }));
      if (r.hit && r.hit.plate) {
        if (agreed && fresh(sid, false, said, votes)) show({ plate: r.hit.plate }, T.readPlate);
      } else if (r.clear && r.read) {
        var seen = r.guard && text.length >= 4 ? text : '';   // the guard fired: r.read is the list plate it may be; show what the reads said
        if ((!key || agreed) && fresh(sid, false, said, votes)) { if (key) show({ plate: r.read }, T.readPlate); else unsure(r.read, seen, cands, r.guard); }
      } else if (r.chars && text.length >= 4) {        // not clear: keep trying (a misread may be a van of the list)
        var fits = function (t) { return t && (M.bestPlate(t, plates) || (M.near && M.near(t, plates) === 0)); };   // one list plate, or two it cannot tell apart
        var listed = E === P && M.bestPlate && (fits(r.text) || fits(r.other));
        if (!listed && r.hint === 'closer') status(T.closer);   // the plate engine found the plate, too small to read: "Move closer"
        else status(T.reading + text + (listed ? T.steady : T.notSure));   // the engine could not confirm a LIST plate (its two reads disagree, or
                                                                      // a place was read without confidence): that van is on the list, never "not on it?"
      } else if (r.hint === 'closer') status(T.closer);
      return r;
    }, function () { S.reading = false; return null; });
  }

  /* ---- panels: remaining plates, typing */
  function openPanel(id) { closePanel(); S.panel = id; $(id).hidden = false; }
  function closePanel() {
    if (!S.panel) return;
    if (S.panel === 'pick' && S.stream) { var p = $('video').play(); if (p && p.catch) p.catch(function () {}); }
    $(S.panel).hidden = true; S.panel = ''; S.prev = null; if (document.activeElement) document.activeElement.blur();
  }
  function li(text, cls) { var e = document.createElement('li'); e.textContent = text; if (cls) e.className = cls; return e; }
  function fillRemain() {
    var ul = $('remain-list'), rest = S.vans                       // every van on the list, sorted
      .map(function (v) { return v.plate || displayPlate({ vin: v.vin }); }).sort(function (a, b) { return norm(a) < norm(b) ? -1 : norm(a) > norm(b) ? 1 : 0; });
    $('remain-t').textContent = S.list ? T.remain + rest.length : T.noList;
    ul.textContent = '';
    rest.forEach(function (p) { ul.appendChild(li(p)); });
  }
  function containing(q) {                             // the list vans whose plate (or, from 5 characters, VIN) contains what was typed
    return q.length < 3 ? [] : S.vans.filter(function (v) { return norm(v.plate).indexOf(q) >= 0 || (q.length >= 5 && norm(v.vin).indexOf(q) >= 0); });
  }
  function suggest() {
    var ul = $('sugg');
    ul.textContent = '';
    containing(norm($('type-in').value)).slice(0, 8).forEach(function (v) {
      var e = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.textContent = v.plate || displayPlate({ vin: v.vin });
      b.addEventListener('click', function () { closePanel(); S.seen.id = ''; show(v.plate ? { plate: v.plate } : { vin: v.vin }, T.readTyped); });
      e.appendChild(b); ul.appendChild(e);
    });
  }

  /* ---- add to home screen, once */
  function a2hs() {
    var standalone = (window.matchMedia && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches)) || navigator.standalone;
    if (standalone || stored(A2HS)) return;
    var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    $('a2hs-t').textContent = ios ? T.ios : T.android;
    $('a2hs').hidden = false;
  }

  /* ---- wiring */
  document.documentElement.lang = DE ? 'de' : 'en';
  $('type-in').placeholder = T.type;
  $('result').addEventListener('click', function () { if (Date.now() - (S.shownAt || 0) > 500) dismiss(); });   // not the tap that opened it
  $('btn-start').addEventListener('click', function () { $('btn-start').hidden = true; unlock(); startCam(); });
  $('btn-torch').addEventListener('click', toggleTorch);
  $('left').addEventListener('click', function () { fillRemain(); openPanel('remain'); });
  $('remain-close').addEventListener('click', closePanel);
  $('btn-type').addEventListener('click', function () { openPanel('typer'); $('type-in').value = ''; suggest(); $('type-in').focus(); });
  $('type-close').addEventListener('click', closePanel);
  $('type-in').addEventListener('input', suggest);
  $('type-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var n = norm($('type-in').value), q = n.length === 17 ? { vin: n } : { plate: n };
    if (n.length < 3) return;
    if (!S.list) return;
    if (!M.findVan(S.vans, q) && containing(n).length) { suggest(); return; }   // part of a list plate: no verdict, tap the right suggestion
    closePanel(); S.seen.id = ''; show(q, T.readTyped);   // typed: the next reading answers
  });
  $('pick-none').textContent = T.none;
  $('pick-none').addEventListener('click', function () {   // back to the camera; the bar: NOT SURE with what was read
    var read = $('pick-read').textContent;
    closePanel(); status(T.noneHint); bar('unsure', T.unsure, read, T.scanQr);
  });
  $('last').addEventListener('click', reopen);
  $('a2hs-x').addEventListener('click', function () { store(A2HS, '1'); $('a2hs').hidden = true; });
  (function swipe() {                                  // swipe down on the list of remaining plates: back to the camera
    var y0 = null, el = $('remain');
    el.addEventListener('touchstart', function (e) { y0 = $('remain-list').scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
    el.addEventListener('touchend', function (e) { if (y0 != null && e.changedTouches[0].clientY - y0 > 70) closePanel(); y0 = null; }, { passive: true });
  })();
  ['pointerdown', 'touchend', 'click'].forEach(function (ev) { document.addEventListener(ev, unlock, { passive: true }); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { dismiss(); if (S.panel === 'pick') closePanel(); stopCam(); }   // the camera is off while the page is not on screen
    else { load(); if (S.want) startCam(); }
  });
  window.addEventListener('online', load);
  if ('serviceWorker' in navigator) try { navigator.serviceWorker.register('sw.js').catch(function () {}); } catch (e) {}

  window.YFApp = { readNow: function () { return readPlate(true); }, reload: load };   // for tests: one plate read of the box right now

  dropOldTicks(); header(); load(); a2hs();
  function auto() { if (stored(CAM_OK)) startCam(); else needTap(); }
  if (navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: 'camera' }).then(function (p) { if (p.state === 'granted') startCam(); else auto(); }, auto);
  } else auto();
})();
