// Netlify replaces the development release marker with a hash of every shell
// asset before publishing. The prior release remains active until its tabs close.
const RELEASE = 'dev-v1';
const CACHE_PREFIX = 'loan-ledger-shell-';
const CACHE_NAME = CACHE_PREFIX + RELEASE;
const SHELL = [
  './', './index.html', './styles.css', './app.js', './auth.js', './auth-config.js', './pwa.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-180.png'
].map(path => new URL(path, self.registration.scope).href);
const HOME = SHELL[0];
const ALLOWED = new Set(SHELL);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(async cache => {
    // Force retrieval of the new release; addAll fails atomically if an asset is unavailable.
    await cache.addAll(SHELL.map(url => new Request(url, {cache: 'reload'})));
  }));
  // Do not skipWaiting: users can finish editing in the current release.
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Only the app's root and explicitly listed static files are cached.
  // Loan data stays in IndexedDB; never cache user records or arbitrary requests.
  const clean = new URL(url.pathname, url.origin).href;
  const key = request.mode === 'navigate' && (clean === HOME || clean === SHELL[1])
    ? HOME : (ALLOWED.has(url.href) ? url.href : null);
  if (!key) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(key)) || fetch(request);
  })());
});
