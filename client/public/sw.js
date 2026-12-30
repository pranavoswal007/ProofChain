/* global self, caches, fetch, URL */
// Versioned static app-shell cache ONLY — never caches /api/*, /uploads/*, landing page /, or lazy 3D chunks
const CACHE_NAME = 'proofchain-shell-v3';
const APP_SHELL_URLS = ['/dashboard', '/index.html', '/manifest.webmanifest', '/icon.svg'];

function isExcludedFromAppShellCache(pathname) {
  return (
    pathname === '/' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/uploads/') ||
    pathname.startsWith('/supplier') ||
    pathname.startsWith('/portal') ||
    pathname.startsWith('/verify/') ||
    /three|HeroChain3D|ShipmentFillBox3D|LandingPage/i.test(pathname)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_URLS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    isExcludedFromAppShellCache(url.pathname)
  ) {
    return;
  }

  const isStaticAsset =
    APP_SHELL_URLS.includes(url.pathname) || url.pathname.startsWith('/assets/');

  if (!isStaticAsset && request.mode !== 'navigate') {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && (isStaticAsset || request.mode === 'navigate')) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() =>
        caches
          .match(request)
          .then(
            (cached) =>
              cached || (request.mode === 'navigate' ? caches.match('/index.html') : undefined),
          ),
      ),
  );
});
