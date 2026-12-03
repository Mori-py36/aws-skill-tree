// サービスワーカー：一度開いたアプリのファイルをスマホの中にしまっておき、
// 電波が弱いときや圏外でもアプリを開けるようにする。
// 方針：しまってあるファイルをすぐに返し、裏で最新版を取りに行って入れ替える
//（次に開いたときに最新版になる）。
// ファイルの構成を大きく変えたときは CACHE_NAME の番号を上げる。

const CACHE_NAME = 'saa-skill-tree-v6';

const APP_FILES = [
  './',
  'index.html',
  'css/style.css',
  'css/theme-silver.css',
  'js/app.js',
  'data/saa-tree.json',
  'data/questions.json',
  'data/glossary.json',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
];

// 初めて開いたとき：アプリのファイルをまとめてしまっておく
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_FILES)));
  self.skipWaiting();
});

// 古い番号の入れ物を片付ける
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: true });
      const latest = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => cached);
      if (cached) {
        event.waitUntil(latest);
        return cached;
      }
      return latest;
    }),
  );
});
