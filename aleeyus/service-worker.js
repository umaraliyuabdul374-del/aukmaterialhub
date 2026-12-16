const SHELL_CACHE_NAME = 'alqalam-shell-v1';
const PDF_CACHE_NAME = 'alqalam-offline-pdfs-v1';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/app.js',
  '/logo.jpg',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png'
];

function isPdfPath(pathname) {
  return /^\/api\/materials\/[^/]+\/file$/.test(pathname)
    || /^\/uploads\/[^/]+\.pdf$/i.test(pathname);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => Promise.all(
        cacheNames
          .filter((name) => name.startsWith('alqalam-shell-') && name !== SHELL_CACHE_NAME)
          .map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) return;

  if (isPdfPath(requestUrl.pathname)) {
    event.respondWith((async () => {
      try {
        const cache = await caches.open(PDF_CACHE_NAME);
        const cacheKey = new Request(`${requestUrl.origin}${requestUrl.pathname}`);
        const savedPdf = await cache.match(cacheKey);
        if (savedPdf) return savedPdf;
      } catch (error) {
        console.error('Could not read the offline PDF cache.', error);
      }

      try {
        return await fetch(request);
      } catch {
        return new Response(
          'This PDF is not saved for offline use. Connect to the internet and choose Save offline first.',
          {
            status: 503,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store'
            }
          }
        );
      }
    })());
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok && (requestUrl.pathname === '/' || requestUrl.pathname === '/index.html')) {
          const cache = await caches.open(SHELL_CACHE_NAME);
          await cache.put('/', response.clone());
        }
        return response;
      } catch {
        try {
          const cachedHome = await caches.match('/');
          if (cachedHome) return cachedHome;
        } catch (error) {
          console.error('Could not read the app shell cache.', error);
        }
        return new Response('Al-Qalam Hub is unavailable offline until it has loaded once online.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
      }
    })());
    return;
  }

  if (requestUrl.pathname === '/app.js' || requestUrl.pathname === '/logo.jpg') {
    event.respondWith(fetch(request).catch(async () => (
      await caches.match(request)
      || new Response('This Al-Qalam Hub resource is unavailable offline.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      })
    )));
  }
});
