/* ============================================================
   모임회비 장부 · 서비스 워커
   홈 화면에 추가했을 때 껍데기(HTML/CSS/JS)를 캐시해 두고,
   장부 데이터는 항상 Supabase 에서 새로 받아 온다.
   index.html · config.js 는 네트워크 우선이라 수정하면 바로 반영된다.
   ============================================================ */
var CACHE = 'moim-dues-v11';
var ASSETS = [
  './',
  './index.html',
  './styles.css?v=11',
  './config.js',
  './core.js?v=11',
  './store.js?v=11',
  './xlsx.js?v=11',
  './app.js?v=11',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './vendor/supabase-js-2.120.0.js',
  './vendor/exceljs.min.js'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(ASSETS); })
      .catch(function () { /* 일부 파일이 없어도 설치는 진행 */ })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) { return k === CACHE ? null : caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  /* 다른 곳(Supabase · OCR 라이브러리 CDN) 요청은 서비스 워커가 손대지 않고
     브라우저가 그대로 보내게 둔다. 캐시에 막혀 사진 인식이 실패하지 않도록. */
  if (url.origin !== self.location.origin) return;

  var fresh = req.mode === 'navigate' || /(index\.html|config\.js|sw\.js|manifest\.json)$/.test(url.pathname);

  if (fresh) {
    e.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); }).catch(function () {});
        return res;
      }).catch(function () {
        return caches.match(req).then(function (hit) {
          return hit || caches.match('./index.html');
        });
      })
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); }).catch(function () {});
        return res;
      });
    })
  );
});
