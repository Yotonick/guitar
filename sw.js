// Приложение открывается без интернета. Код: сначала сеть, при обрыве — сохранённая копия.
// Звуки и песни хранят сами sounds.js и data.js, здесь их не трогаем.
const CACHE = 'guitar-shell-3';
const SHELL = [
  './', 'config.js', 'manifest.webmanifest', 'css/style.css', 'icons/icon-192.png',
  ...['amp', 'app', 'data', 'drummap', 'fretboard', 'gpscore', 'highway', 'jam', 'leadai', 'lesson', 'practice', 'progress', 'riff', 'riffai', 'scales', 'songmap', 'songpick', 'sounds', 'technique', 'texfix', 'texttab', 'theme', 'timeline', 'tuner', 'tunings', 'video', 'wake'].map((f) => `js/${f}.js`),
  ...[400, 500, 600, 700, 800].flatMap((w) => [`fonts/inter-cyrillic-${w}-normal.woff2`, `fonts/inter-latin-${w}-normal.woff2`]),
  'vendor/alphatab/alphaTab.min.js', 'vendor/alphatab/font/Bravura.woff2',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('guitar-shell-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/soundfont/')) return;
  const fixed = /\/(fonts|vendor|icons)\//.test(url.pathname);
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const saved = () => c.match(e.request, { ignoreSearch: true });
    if (fixed) { const hit = await saved(); if (hit) return hit; }
    try {
      const res = await fetch(e.request);
      if (res.ok) c.put(url.origin + url.pathname, res.clone()).catch(() => {});
      return res;
    } catch (err) {
      const hit = await saved();
      if (hit) return hit;
      throw err;
    }
  })());
});
