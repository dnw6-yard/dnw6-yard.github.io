/* Yard finder service worker: the page keeps working on weak signal.
   - list.json: always fetched fresh from the network; only when that fails or takes over 4 s is the last saved copy served, marked "X-YF-Saved: 1"
     so the page says it is a saved list (with its time) and never presents it as new.
   - the page itself (index.html, app.js, ...): served from the cache at once and refreshed from the network in the background.
   - vendor/ (pinned library versions that never change in place): from the cache, fetched once. Bump VERSION when they change.
   Only GET requests to this same site, for the files named here, without a query string, and only complete same-site answers are kept. */
'use strict';
var VERSION = 'yf-2';                                     // bump when a vendor/ file changes
var SHELL = ['./', 'index.html', 'app.js', 'style.css', 'match.js', 'plate.js', 'ocr.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-180.png', 'vendor/jsQR.js'];
var VENDOR = ['vendor/tesseract/tesseract.min.js', 'vendor/tesseract/worker.min.js', 'vendor/tesseract/tesseract-core-lstm.wasm.js', 'vendor/tesseract/eng.traineddata.gz',
              'vendor/ort/ort.wasm.min.js', 'vendor/ort/ort-wasm-simd-threaded.mjs', 'vendor/ort/ort-wasm-simd-threaded.wasm', 'vendor/plate/cct_s_v2_global.onnx'];
var BASE = new URL('./', self.location.href);
function path(p) { return new URL(p, BASE).pathname; }
var KNOWN = {};
SHELL.forEach(function (p) { KNOWN[path(p)] = 'shell'; });
VENDOR.forEach(function (p) { KNOWN[path(p)] = 'vendor'; });
var LIST = path('list.json');

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    return Promise.all(SHELL.concat(VENDOR).map(function (p) {   // one missing file does not stop the rest being saved
      return fetch(p, { cache: 'no-cache', credentials: 'omit' }).then(function (r) { if (keep(r)) return c.put(path(p), r); }).catch(function () {});   // a cut-off body or a full disk too
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== VERSION && k.indexOf('yf-') === 0; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function keep(r) { return r && r.ok && r.status === 200 && r.type === 'basic' && !r.redirected; }

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var u = new URL(req.url);
  if (u.origin !== self.location.origin || u.search) return;   // anything else goes straight to the network, never cached
  var p = u.pathname, kind = p === LIST ? 'list' : KNOWN[p] || (req.mode === 'navigate' && p === BASE.pathname ? 'shell' : '');
  if (!kind) return;
  if (kind === 'list') e.respondWith(listFirst(e));
  else if (kind === 'vendor') e.respondWith(cacheFirst(p));
  else e.respondWith(fromCacheThenRefresh(p, e));
});

function gen(r) {                                        // the list's time, or null for anything that is not a whole list (a cut-off upload)
  return r.clone().json().then(function (j) { return j && typeof j.generated === 'string' && Array.isArray(j.vans) ? j.generated : null; }, function () { return null; });
}
function older(a, b) {                                   // a before b; a saved time more than a day ahead (a wrong clock) never wins
  var x = new Date(a).getTime(), y = new Date(b).getTime();
  return !isNaN(x) && !isNaN(y) && y <= Date.now() + 864e5 && x < y;
}
var inflight = null;                                     // one network fetch of the list at a time (weak signal: they would pile up)
function saved(c) {
  return c.match(LIST).then(function (old) {
    if (!old) return null;
    return old.blob().then(function (b) {
      var h = new Headers(old.headers); h.set('X-YF-Saved', '1');
      return new Response(b, { status: 200, statusText: 'OK', headers: h });
    });
  });
}
function listFirst(e) {
  return caches.open(VERSION).then(function (c) {
    if (!inflight) {
      var ac = typeof AbortController === 'function' ? new AbortController() : null, stop = setTimeout(function () { if (ac) ac.abort(); }, 25000);
      inflight = fetch(LIST, { cache: 'no-store', credentials: 'omit', signal: ac ? ac.signal : undefined }).then(function (r) {
        if (!keep(r)) throw new Error('no list');
        return gen(r).then(function (g) {
          if (!g) throw new Error('bad list');
          return c.match(LIST).then(function (old) { return old ? gen(old) : null; }).then(function (og) {
            if (!og || !older(g, og)) return c.put(LIST, r.clone());   // never save an older list over a newer one
          }).catch(function () {}).then(function () { return r; });    // a failed save still hands the good list to the page
        });
      });
      inflight.then(function () { clearTimeout(stop); inflight = null; }, function () { clearTimeout(stop); inflight = null; });   // a stalled fetch is dropped after 25 s
    }
    var net = inflight.then(function (r) { return r.clone(); });
    e.waitUntil(net.catch(function () {}));
    var slow = new Promise(function (res) { setTimeout(res, 4000); });   // weak signal: after 4 s the saved list (marked saved), the page asks again later
    var none = new Response('', { status: 503, statusText: 'Offline' });
    return Promise.race([net, slow.then(function () { return saved(c).then(function (s) { return s || net; }); })])
      .catch(function () { return saved(c).then(function (s) { return s || none; }); });
  });
}

function cacheFirst(p) {
  return caches.open(VERSION).then(function (c) {
    return c.match(p).then(function (hit) {
      return hit || fetch(p, { credentials: 'omit' }).then(function (r) { if (keep(r)) c.put(p, r.clone()); return r; });
    });
  });
}

function fromCacheThenRefresh(p, e) {
  return caches.open(VERSION).then(function (c) {
    var net = fetch(p, { cache: 'no-cache', credentials: 'omit' }).then(function (r) { if (keep(r)) return c.put(p, r.clone()).then(function () { return r; }); return r; });
    e.waitUntil(net.catch(function () {}));
    return c.match(p).then(function (hit) { return hit || net; });
  });
}
