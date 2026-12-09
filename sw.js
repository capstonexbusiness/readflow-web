// The build stamps BUILD_ID, so every published version installs a fresh service worker.
const BUILD_ID = '20261209180649-2q43';
const CACHE_PREFIX = 'readflow-';
const CACHE_NAME = CACHE_PREFIX + BUILD_ID;
// Text recognition files are large (about 12 MB) and rarely change: they live in their own cache
// that survives app updates, so they are downloaded once.
const OCR_CACHE = 'readflow-ocr-v1';
// The storyteller voice engine (about 31 MB), kept across app updates the same way.
const VOICE_ENGINE_CACHE = 'readflow-voice-engine-v1';
const STABLE_CACHES = [OCR_CACHE, VOICE_ENGINE_CACHE];
const NAVIGATION_TIMEOUT_MS = 3500;

// Paths are relative to the service worker's scope so the app also works under a sub-path
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './icon-192.svg',
  './icon-512.svg',
  './icon-192.png',
  './icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll(STATIC_ASSETS.map((u) => new Request(u, { cache: 'reload' })));
        // Cache every built file (scripts, styles, fonts, PDF worker) so the app works offline at once
        try {
          const res = await fetch('./precache-manifest.json', { cache: 'no-store' });
          if (res.ok) {
            const files = await res.json();
            await cache.addAll(files.map((f) => './' + f));
          }
        } catch {
          // Offline during install: files are still cached as they are used
        }
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        // Keep this version and the one before it: a page that is still open on the previous
        // version can then still load the parts it has not loaded yet.
        const versions = keys.filter((k) => k.startsWith(CACHE_PREFIX) && !STABLE_CACHES.includes(k) && k !== CACHE_NAME);
        const keep = new Set([CACHE_NAME, ...STABLE_CACHES, versions[versions.length - 1]]);
        return Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k)));
      })
      .then(() => self.clients.claim())
  );
});

function isCacheable(request, response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return false;
  // A server that answers unknown paths with the app page must not have that page stored
  // in place of a script or style.
  const type = response.headers.get('content-type') || '';
  if (request.mode !== 'navigate' && request.destination !== 'document' && type.includes('text/html')) return false;
  return true;
}

function putInCache(cacheName, request, response) {
  if (!isCacheable(request, response)) return;
  const copy = response.clone();
  caches.open(cacheName).then((cache) => cache.put(request, copy)).catch(() => {});
}

// The app page: always try the network first, so a new version shows on the next open.
// Fall back to the cached page when offline or when the network is too slow.
function handleNavigation(event) {
  return new Promise((resolve) => {
    let settled = false;
    const fallback = async () => {
      if (settled) return;
      const cached =
        (await caches.match(event.request, { ignoreSearch: true, ignoreVary: true })) ||
        (await caches.match('./index.html', { ignoreVary: true })) ||
        (await caches.match('./', { ignoreVary: true }));
      if (cached && !settled) {
        settled = true;
        resolve(cached);
      }
    };
    const timer = setTimeout(fallback, NAVIGATION_TIMEOUT_MS);
    fetch(event.request)
      .then((response) => {
        clearTimeout(timer);
        if (response && response.ok) putInCache(CACHE_NAME, event.request, response);
        if (!settled) {
          settled = true;
          resolve(response);
        }
      })
      .catch(async () => {
        clearTimeout(timer);
        await fallback();
        if (!settled) {
          settled = true;
          resolve(new Response('Offline', { status: 503, statusText: 'Offline' }));
        }
      });
  });
}

// Files whose name never changes for a given content: cache first, no re-download.
function cacheFirst(event, cacheName) {
  return caches.match(event.request, { ignoreVary: true }).then(
    (cached) =>
      cached ||
      fetch(event.request).then((response) => {
        putInCache(cacheName, event.request, response);
        return response;
      })
  );
}

// Everything else: answer from the cache at once and refresh it in the background.
function staleWhileRevalidate(event) {
  return caches.match(event.request, { ignoreVary: true }).then((cached) => {
    const network = fetch(event.request)
      .then((response) => {
        putInCache(CACHE_NAME, event.request, response);
        return response;
      })
      .catch(() => cached || new Response('Offline', { status: 503, statusText: 'Offline' }));
    return cached || network;
  });
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // Only this app's own files; never foreign API calls or non-http protocols
  if (!url.protocol.startsWith('http') || url.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(handleNavigation(event));
    return;
  }
  const scope = new URL(self.registration.scope);
  const path = url.pathname.startsWith(scope.pathname) ? url.pathname.slice(scope.pathname.length) : url.pathname;
  if (path.startsWith('ocr/')) {
    event.respondWith(cacheFirst(event, OCR_CACHE));
    return;
  }
  if (path.startsWith('piper/')) {
    event.respondWith(cacheFirst(event, VOICE_ENGINE_CACHE));
    return;
  }
  if (path.startsWith('assets/') || path.startsWith('pdfjs/')) {
    event.respondWith(cacheFirst(event, CACHE_NAME));
    return;
  }
  event.respondWith(staleWhileRevalidate(event));
});
